"""The review question's read model and its writer, called directly.

``get_ai_context`` is the read model the protocol page, the researcher MCP tool
and the prompt builder share; ``set_ai_context`` is the writer behind the MCP
tool's slots and switch. The REST pair that used to front them is gone: the
page saves through ``PATCH /protocol`` (``test_protocol_page_save.py``), and the
MCP tool's wire behaviour lives in ``mcp/test_mcp_review_question.py``.

Direct calls, so the service's own branches register in coverage.
"""

from __future__ import annotations

import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.project_ai_context import (
    ProjectNotFoundError,
    StaleProtocolRevisionError,
    build_review_question,
    get_ai_context,
    set_ai_context,
)
from tests.integration.conftest import SEED


def _slot(description: str = "", inclusion=None, exclusion=None) -> dict:
    return {
        "description": description,
        "inclusion": inclusion or [],
        "exclusion": exclusion or [],
    }


async def _set_raw(db: AsyncSession, project_id: UUID, picots, review_type: str) -> None:
    await db.execute(
        text(
            "UPDATE public.projects SET picots_config_ai_review = CAST(:p AS jsonb), "
            "review_type = CAST(:rt AS review_type) WHERE id = :pid"
        ),
        {
            "p": None if picots is None else json.dumps(picots),
            "rt": review_type,
            "pid": str(project_id),
        },
    )
    await db.flush()
    db.expire_all()


async def _set_eligibility(db: AsyncSession, eligibility: dict, design: dict) -> None:
    await db.execute(
        text(
            "UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb), "
            "study_design = CAST(:d AS jsonb) WHERE id = :pid"
        ),
        {"e": json.dumps(eligibility), "d": json.dumps(design), "pid": str(SEED.primary_project)},
    )
    await db.flush()
    db.expire_all()


async def _write(
    db: AsyncSession,
    *,
    slots: dict[str, dict] | None = None,
    enabled: bool | None = None,
) -> dict:
    """``set_ai_context`` on the revision read just before, as the MCP tool does."""
    read = await get_ai_context(db, SEED.primary_project)
    return await set_ai_context(
        db,
        SEED.primary_project,
        slot_updates=slots,
        picots_enabled=enabled,
        expected_revision=read["revision"],
    )


async def _stored(db: AsyncSession) -> tuple[int, object]:
    row = (
        await db.execute(
            text(
                "SELECT protocol_revision, picots_config_ai_review FROM public.projects "
                "WHERE id = :pid"
            ),
            {"pid": str(SEED.primary_project)},
        )
    ).one()
    return row[0], row[1]


@pytest.mark.asyncio
async def test_a_write_returns_the_preview_the_model_would_get(db_session: AsyncSession) -> None:
    """The preview is rendered from what was STORED, not echoed back.

    Echoing the request would let the screen show a review question the AI never
    received — the exact failure the run view's sibling field exists to prevent.
    """
    await _set_raw(db_session, SEED.primary_project, None, "predictive_model")

    data = await _write(
        db_session,
        slots={
            "population": _slot("Adults with heart failure", inclusion=["NYHA II-IV"]),
            "outcomes": _slot("30-day readmission"),
        },
    )

    assert data["preview"] == (
        "- Population: Adults with heart failure\n"
        "  Include: NYHA II-IV\n"
        "- Outcome(s): 30-day readmission"
    )
    assert data["picots"]["population"]["inclusion"] == ["NYHA II-IV"]
    await db_session.rollback()


@pytest.mark.asyncio
async def test_the_labels_are_the_instrument_wording_the_prompt_emits(
    db_session: AsyncSession,
) -> None:
    await _set_raw(db_session, SEED.primary_project, None, "predictive_model")

    labels = (await get_ai_context(db_session, SEED.primary_project))["labels"]

    assert labels["index_models"] == "Index model(s)"
    assert labels["comparator_models"] == "Comparator model(s)"
    assert labels["population"] == "Population"
    await db_session.rollback()


@pytest.mark.asyncio
async def test_the_labels_follow_a_non_predictive_review_type(db_session: AsyncSession) -> None:
    await _set_raw(db_session, SEED.primary_project, None, "diagnostic")

    labels = (await get_ai_context(db_session, SEED.primary_project))["labels"]

    assert labels["index_models"] == "Index test"
    assert labels["comparator_models"] == "Reference standard"
    await db_session.rollback()


@pytest.mark.asyncio
async def test_a_legacy_nested_timing_reads_back_flat(db_session: AsyncSession) -> None:
    """The read model shows the same text the prompt renders, on any stored shape.

    A project untouched since before migration 0063 still holds the nested pair;
    reading it through the prompt's own reader is what stops the page from
    showing an empty Timing box for a slot the model is being told about.
    """
    await _set_raw(
        db_session,
        SEED.primary_project,
        {
            "timing": {
                "prediction_moment": _slot("At discharge"),
                "prediction_horizon": _slot("30-day horizon"),
            }
        },
        "predictive_model",
    )

    read = await get_ai_context(db_session, SEED.primary_project)

    assert read["picots"]["timing"]["description"] == "At discharge; 30-day horizon"
    await db_session.rollback()


@pytest.mark.asyncio
async def test_the_switch_round_trips_and_silences_the_preview(db_session: AsyncSession) -> None:
    await _set_raw(
        db_session, SEED.primary_project, {"population": _slot("Adults")}, "predictive_model"
    )

    off = await _write(db_session, enabled=False)

    assert off["picots_enabled"] is False
    assert off["preview"] is None
    # The stored question survives being switched off — this is a mute, not a delete.
    assert off["picots"]["population"]["description"] == "Adults"
    on = await _write(db_session, enabled=True)
    assert on["picots_enabled"] is True
    assert on["preview"] == "- Population: Adults"
    await db_session.rollback()


@pytest.mark.asyncio
async def test_writing_only_the_switch_does_not_erase_the_question(
    db_session: AsyncSession,
) -> None:
    await _set_raw(
        db_session, SEED.primary_project, {"population": _slot("Adults")}, "predictive_model"
    )

    await _write(db_session, enabled=True)
    read = await get_ai_context(db_session, SEED.primary_project)

    assert read["picots"]["population"]["description"] == "Adults"
    await db_session.rollback()


@pytest.mark.asyncio
async def test_a_slot_write_keeps_the_other_slots(db_session: AsyncSession) -> None:
    await _set_raw(
        db_session,
        SEED.primary_project,
        {"population": _slot("Adults"), "outcomes": _slot("Mortality")},
        "predictive_model",
    )

    data = await _write(db_session, slots={"population": _slot("Children")})

    assert data["picots"]["population"]["description"] == "Children"
    assert data["picots"]["outcomes"]["description"] == "Mortality"
    await db_session.rollback()


@pytest.mark.asyncio
async def test_the_write_preserves_sibling_settings_keys(db_session: AsyncSession) -> None:
    """``projects.settings`` also holds the blind-review control.

    An unlocked or whole-column write here could drop
    ``managers_see_reviewers`` — flipping a security control back on by
    accident, which is why this write takes the row lock.
    """
    await db_session.execute(
        text(
            "UPDATE public.projects SET settings = "
            '\'{"managers_see_reviewers": {"extraction": true}}\'::jsonb WHERE id = :pid'
        ),
        {"pid": str(SEED.primary_project)},
    )
    await db_session.flush()
    db_session.expire_all()

    await _write(db_session, enabled=False)

    settings = (
        await db_session.execute(
            text("SELECT settings FROM public.projects WHERE id = :pid"),
            {"pid": str(SEED.primary_project)},
        )
    ).scalar()
    assert settings["managers_see_reviewers"] == {"extraction": True}
    assert settings["ai_context"] == {"picots": False}
    await db_session.rollback()


@pytest.mark.asyncio
async def test_the_service_refuses_a_project_that_is_not_there(db_session: AsyncSession) -> None:
    """Both halves raise the one error the callers map."""
    with pytest.raises(ProjectNotFoundError):
        await get_ai_context(db_session, uuid4())
    with pytest.raises(ProjectNotFoundError):
        await set_ai_context(
            db_session, uuid4(), slot_updates=None, picots_enabled=True, expected_revision=1
        )
    await db_session.rollback()


@pytest.mark.asyncio
async def test_a_stale_expected_revision_raises_and_writes_nothing(
    db_session: AsyncSession,
) -> None:
    await _set_raw(
        db_session, SEED.primary_project, {"population": _slot("Adults")}, "predictive_model"
    )
    revision, picots = await _stored(db_session)

    with pytest.raises(StaleProtocolRevisionError) as info:
        await set_ai_context(
            db_session,
            SEED.primary_project,
            slot_updates={"population": _slot("Children")},
            picots_enabled=None,
            expected_revision=revision + 5,
        )

    assert info.value.status_code == 409
    assert info.value.code == "STALE_VALUE"
    assert info.value.details is not None
    assert info.value.details["current_revision"] == revision
    assert info.value.details["current"]["picots"]["population"]["description"] == "Adults"
    db_session.expire_all()
    assert await _stored(db_session) == (revision, picots)
    await db_session.rollback()


@pytest.mark.asyncio
async def test_a_matching_expected_revision_saves_and_returns_the_next_one(
    db_session: AsyncSession,
) -> None:
    await _set_raw(
        db_session, SEED.primary_project, {"population": _slot("Adults")}, "predictive_model"
    )
    revision, _ = await _stored(db_session)
    assert (await get_ai_context(db_session, SEED.primary_project))["revision"] == revision

    data = await _write(db_session, slots={"population": _slot("Children")})

    assert data["picots"]["population"]["description"] == "Children"
    assert data["revision"] == revision + 1
    await db_session.rollback()


@pytest.mark.asyncio
async def test_a_legacy_over_bound_row_still_reads(db_session: AsyncSession) -> None:
    """Bounds apply to writes only; rows stored before them keep reading."""
    await _set_raw(
        db_session,
        SEED.primary_project,
        {"population": _slot("Adults", inclusion=[f"c{i}" for i in range(60)])},
        "predictive_model",
    )

    read = await get_ai_context(db_session, SEED.primary_project)

    assert len(read["picots"]["population"]["inclusion"]) == 60
    await db_session.rollback()


@pytest.mark.asyncio
async def test_the_preview_carries_eligibility_and_study_designs(
    db_session: AsyncSession,
) -> None:
    await _set_raw(
        db_session, SEED.primary_project, {"population": _slot("Adults")}, "predictive_model"
    )
    await _set_eligibility(
        db_session,
        {"inclusion": ["English"], "exclusion": ["abstracts"], "notes": "NOTE"},
        {"types": ["cohort"], "notes": "NOTE"},
    )

    read = await get_ai_context(db_session, SEED.primary_project)

    assert read["preview"] == (
        "- Population: Adults\n"
        "Eligibility:\n"
        "  Include: English\n"
        "  Exclude: abstracts\n"
        "Eligible study designs: cohort"
    )
    await db_session.rollback()


@pytest.mark.asyncio
async def test_the_switch_silences_eligibility_too(db_session: AsyncSession) -> None:
    await _set_raw(db_session, SEED.primary_project, None, "predictive_model")
    await _set_eligibility(db_session, {"inclusion": ["English"]}, {"types": ["cohort"]})

    on = await get_ai_context(db_session, SEED.primary_project)
    assert on["preview"] is not None
    assert "Eligibility:\n  Include: English" in on["preview"]

    off = await _write(db_session, enabled=False)

    assert off["preview"] is None
    await db_session.rollback()


@pytest.mark.asyncio
async def test_the_builder_returns_the_preview_text_and_mutes_with_the_switch(
    db_session: AsyncSession,
) -> None:
    """``build_review_question`` and the read model's preview render the same row identically."""
    await _set_raw(
        db_session, SEED.primary_project, {"outcomes": _slot("Mortality")}, "interventional"
    )
    await _set_eligibility(db_session, {"exclusion": ["animal studies"]}, {"types": ["RCT"]})

    built = await build_review_question(db_session, SEED.primary_project)
    read = await get_ai_context(db_session, SEED.primary_project)

    assert built is not None
    assert built.text == (
        "- Outcome(s): Mortality\n"
        "Eligibility:\n"
        "  Exclude: animal studies\n"
        "Eligible study designs: RCT"
    )
    assert built.text == read["preview"]

    await _write(db_session, enabled=False)
    muted = await build_review_question(db_session, SEED.primary_project)
    assert muted is not None
    assert muted.text is None
    await db_session.rollback()
