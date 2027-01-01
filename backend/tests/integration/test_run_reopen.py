"""Reopen flow: finalized run → new run with seeded proposals.

Validates the "Option C" reopen contract end-to-end against the live
endpoints:

  1. Cannot reopen a run that isn't finalized.
  2. Reopening a finalized run produces a NEW run that:
       - is the same (project, article, template) tuple,
       - lands in stage=REVIEW,
       - carries `parent_run_id` in `parameters`,
       - is seeded with one ``source='system'`` proposal per
         PublishedState in the old run.
  3. The old run is untouched (still finalized, PublishedStates intact).
"""

from collections.abc import AsyncGenerator
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import TokenPayload, get_current_user
from app.main import app
from tests.integration.conftest import SEED


@pytest_asyncio.fixture
async def auth_as_profile(
    db_session: AsyncSession,
) -> AsyncGenerator[UUID, None]:
    del db_session  # kept for fixture-dependency ordering; the seed runs first
    profile_id = SEED.primary_profile

    async def override_get_current_user() -> TokenPayload:
        return TokenPayload(
            sub=str(profile_id),
            email="test@example.com",
            role="authenticated",
            aal="aal1",
        )

    app.dependency_overrides[get_current_user] = override_get_current_user
    yield profile_id


async def _pick_fixtures(db: AsyncSession) -> tuple[str, str, str, str, str] | None:
    project_id = (
        await db.execute(
            text("SELECT id FROM public.projects WHERE id = :pid"),
            {"pid": str(SEED.primary_project)},
        )
    ).scalar()
    article_id = (
        await db.execute(
            text("SELECT id FROM public.articles WHERE project_id = :pid LIMIT 1"),
            {"pid": project_id},
        )
    ).scalar()
    template_id = (
        await db.execute(
            text(
                "SELECT id FROM public.project_extraction_templates WHERE project_id = :pid LIMIT 1"
            ),
            {"pid": project_id},
        )
    ).scalar()
    if not (project_id and article_id and template_id):
        return None
    pair = (
        await db.execute(
            text(
                """
                SELECT i.id, f.id
                FROM public.extraction_instances i
                JOIN public.extraction_entity_types et ON et.id = i.entity_type_id
                JOIN public.extraction_fields f ON f.entity_type_id = et.id
                WHERE i.template_id = :tid
                LIMIT 1
                """
            ),
            {"tid": template_id},
        )
    ).first()
    if pair is None:
        return None
    instance_id, field_id = pair
    return (
        str(project_id),
        str(article_id),
        str(template_id),
        str(instance_id),
        str(field_id),
    )


async def _drive_run_to_finalized(
    db_client: AsyncClient,
    project_id: str,
    article_id: str,
    template_id: str,
    instance_id: str,
    field_id: str,
) -> str:
    """Walk a fresh run through pending → finalized so we have a finalized
    run to reopen. Returns the run id."""
    create = await db_client.post(
        "/api/v1/runs",
        json={
            "project_id": project_id,
            "article_id": article_id,
            "project_template_id": template_id,
        },
    )
    assert create.status_code == 201, create.text
    run_id = create.json()["data"]["id"]

    for stage in ("extract", "consensus"):
        adv = await db_client.post(f"/api/v1/runs/{run_id}/advance", json={"target_stage": stage})
        assert adv.status_code == 200, adv.text

    consensus = await db_client.post(
        f"/api/v1/runs/{run_id}/consensus",
        json={
            "instance_id": instance_id,
            "field_id": field_id,
            "mode": "manual_override",
            "value": {"value": 11},
            "rationale": "initial publish",
        },
    )
    assert consensus.status_code == 201, consensus.text

    final = await db_client.post(
        f"/api/v1/runs/{run_id}/advance", json={"target_stage": "finalized"}
    )
    assert final.status_code == 200, final.text
    return run_id


@pytest.mark.asyncio
async def test_reopen_rejected_when_run_is_not_finalized(
    db_client: AsyncClient,
    db_session: AsyncSession,
    auth_as_profile: UUID,  # noqa: ARG001
) -> None:
    fx = await _pick_fixtures(db_session)
    if fx is None:
        pytest.skip("Need projects + articles + template + instance/field fixture")
    project_id, article_id, template_id, _, _ = fx

    create = await db_client.post(
        "/api/v1/runs",
        json={
            "project_id": project_id,
            "article_id": article_id,
            "project_template_id": template_id,
        },
    )
    assert create.status_code == 201
    run_id = create.json()["data"]["id"]

    res = await db_client.post(f"/api/v1/runs/{run_id}/reopen")
    assert res.status_code == 400


@pytest.mark.asyncio
async def test_reopen_rejected_when_run_is_unknown(
    db_client: AsyncClient,
    auth_as_profile: UUID,  # noqa: ARG001
) -> None:
    res = await db_client.post("/api/v1/runs/00000000-0000-0000-0000-000000000000/reopen")
    assert res.status_code == 404


@pytest.mark.asyncio
async def test_reopen_creates_new_run_seeded_from_published_states(
    db_client: AsyncClient,
    db_session: AsyncSession,
    auth_as_profile: UUID,  # noqa: ARG001
) -> None:
    fx = await _pick_fixtures(db_session)
    if fx is None:
        pytest.skip("Need projects + articles + template + instance/field fixture")
    project_id, article_id, template_id, instance_id, field_id = fx

    old_run_id = await _drive_run_to_finalized(
        db_client, project_id, article_id, template_id, instance_id, field_id
    )

    res = await db_client.post(f"/api/v1/runs/{old_run_id}/reopen")
    assert res.status_code == 201, res.text
    new_run = res.json()["data"]

    # The new run is a NEW row.
    assert new_run["id"] != old_run_id
    # Same coordinates.
    assert new_run["project_id"] == project_id
    assert new_run["article_id"] == article_id
    assert new_run["template_id"] == template_id
    # Lands in EXTRACT (so the form can record decisions immediately).
    assert new_run["stage"] == "extract"
    # Lineage is captured in parameters.
    assert new_run["parameters"]["parent_run_id"] == old_run_id
    assert "reopened_at" in new_run["parameters"]
    assert "reopened_by" in new_run["parameters"]

    # The new run carries one system-source ProposalRecord per
    # PublishedState that existed in the old run.
    seeded = (
        await db_session.execute(
            text(
                """
                SELECT instance_id, field_id, source, proposed_value
                FROM public.extraction_proposal_records
                WHERE run_id = :rid
                """
            ),
            {"rid": new_run["id"]},
        )
    ).all()
    assert len(seeded) >= 1
    for row in seeded:
        assert row[2] == "system"
        # The seeded value mirrors what we published in the old run.
        assert row[3] == {"value": 11}

    # Old run is untouched.
    old_after = (
        await db_session.execute(
            text("SELECT stage, status FROM public.extraction_runs WHERE id = :rid"),
            {"rid": old_run_id},
        )
    ).first()
    assert old_after is not None
    assert old_after[0] == "finalized"
    assert old_after[1] == "completed"

    # Old PublishedState still exists alongside the new run's own (yet to be created).
    old_published_count = (
        await db_session.execute(
            text("SELECT COUNT(*) FROM public.extraction_published_states WHERE run_id = :rid"),
            {"rid": old_run_id},
        )
    ).scalar()
    assert old_published_count == 1


@pytest.mark.asyncio
async def test_reopen_again_after_child_finalized_forks_fresh_run(
    db_client: AsyncClient,
    db_session: AsyncSession,
    auth_as_profile: UUID,  # noqa: ARG001
) -> None:
    """Regression for #152.

    Reopen → drive the child to finalized → reopen the SAME parent again. The
    idempotency guard must NOT return the now-finalized child (a read-only run);
    it must fork a fresh editable revision. Before the fix the guard only
    excluded ``cancelled`` children, so the finalized child was handed back and
    the reopen button appeared to do nothing.
    """
    fx = await _pick_fixtures(db_session)
    if fx is None:
        pytest.skip("Need projects + articles + template + instance/field fixture")
    project_id, article_id, template_id, instance_id, field_id = fx

    old_run_id = await _drive_run_to_finalized(
        db_client, project_id, article_id, template_id, instance_id, field_id
    )

    # First reopen → child lands in REVIEW.
    first = await db_client.post(f"/api/v1/runs/{old_run_id}/reopen")
    assert first.status_code == 201, first.text
    child_id = first.json()["data"]["id"]
    assert child_id != old_run_id

    # A second reopen *before* the child is finalized resumes the same live
    # child idempotently — HTTP 200, not a fresh 201 (#153).
    again = await db_client.post(f"/api/v1/runs/{old_run_id}/reopen")
    assert again.status_code == 200, again.text
    assert again.json()["data"]["id"] == child_id, "live child must be returned idempotently"

    # Drive the child (REVIEW) all the way to finalized.
    adv = await db_client.post(
        f"/api/v1/runs/{child_id}/advance", json={"target_stage": "consensus"}
    )
    assert adv.status_code == 200, adv.text
    cons = await db_client.post(
        f"/api/v1/runs/{child_id}/consensus",
        json={
            "instance_id": instance_id,
            "field_id": field_id,
            "mode": "manual_override",
            "value": {"value": 12},
            "rationale": "second publish",
        },
    )
    assert cons.status_code == 201, cons.text
    fin = await db_client.post(
        f"/api/v1/runs/{child_id}/advance", json={"target_stage": "finalized"}
    )
    assert fin.status_code == 200, fin.text

    # Reopen the ORIGINAL parent again: the finalized child is no longer a live
    # child, so a NEW editable revision must be forked.
    second = await db_client.post(f"/api/v1/runs/{old_run_id}/reopen")
    assert second.status_code == 201, second.text
    grandchild = second.json()["data"]
    assert grandchild["id"] != child_id, "must not return the finalized child"
    assert grandchild["stage"] == "extract", "the forked revision must be editable"
    assert grandchild["parameters"]["parent_run_id"] == old_run_id


# ===================== Keep what was published =====================


async def _reopened_run(
    db_client: AsyncClient, db_session: AsyncSession
) -> tuple[str, str, str, str]:
    """A reopened run with one value published before: (parent, run, instance, field)."""
    fx = await _pick_fixtures(db_session)
    if fx is None:
        pytest.skip("Need projects + articles + template + instance/field fixture")
    project_id, article_id, template_id, instance_id, field_id = fx
    parent = await _drive_run_to_finalized(
        db_client, project_id, article_id, template_id, instance_id, field_id
    )
    res = await db_client.post(f"/api/v1/runs/{parent}/reopen")
    assert res.status_code == 201, res.text
    return parent, res.json()["data"]["id"], instance_id, field_id


async def _keep(db_client: AsyncClient, run_id: str, *coords: tuple[str, str]) -> Response:
    return await db_client.post(
        f"/api/v1/runs/{run_id}/decisions/keep-published",
        json={"coordinates": [{"instance_id": i, "field_id": f} for i, f in coords]},
    )


@pytest.mark.asyncio
async def test_kept_value_is_the_callers_own_decision_and_survives_publishing(
    db_client: AsyncClient,
    db_session: AsyncSession,
    auth_as_profile: UUID,
) -> None:
    parent, run_id, instance_id, field_id = await _reopened_run(db_client, db_session)

    # Nobody's answer before the click: a reopened run carries no decision.
    view = (await db_client.get(f"/api/v1/runs/{run_id}/view")).json()["data"]
    assert view["decisions"] == []
    assert view["current_values"] == []

    res = await _keep(db_client, run_id, (instance_id, field_id))
    assert res.status_code == 201, res.text
    (kept,) = res.json()["data"]["decisions"]
    assert kept["reviewer_id"] == str(auth_as_profile)
    assert kept["decision"] == "edit"
    assert kept["value"] == {"value": 11}
    # Not an AI answer, so no proposal link; where it came from is in the rationale.
    assert kept["proposal_record_id"] is None
    assert parent in kept["rationale"]

    view = (await db_client.get(f"/api/v1/runs/{run_id}/view")).json()["data"]
    assert [v["value"] for v in view["current_values"]] == [{"value": 11}]

    adv = await db_client.post(f"/api/v1/runs/{run_id}/advance", json={"target_stage": "consensus"})
    assert adv.status_code == 200, adv.text
    done = await db_client.post(f"/api/v1/runs/{run_id}/approve-finalize")
    assert done.status_code == 200, done.text
    view = (await db_client.get(f"/api/v1/runs/{run_id}/view")).json()["data"]
    assert [p["value"] for p in view["published_states"]] == [{"value": 11}]


@pytest.mark.asyncio
async def test_keep_published_never_replaces_an_answer_given_meanwhile(
    db_client: AsyncClient,
    db_session: AsyncSession,
    auth_as_profile: UUID,  # noqa: ARG001
) -> None:
    _, run_id, instance_id, field_id = await _reopened_run(db_client, db_session)
    typed = await db_client.post(
        f"/api/v1/runs/{run_id}/decisions",
        json={
            "instance_id": instance_id,
            "field_id": field_id,
            "decision": "edit",
            "value": {"value": 12},
        },
    )
    assert typed.status_code == 201, typed.text

    res = await _keep(db_client, run_id, (instance_id, field_id))
    assert res.status_code == 201, res.text
    assert res.json()["data"]["decisions"] == []

    # A cleared answer is no answer: the person may take the published one again.
    cleared = await db_client.post(
        f"/api/v1/runs/{run_id}/decisions",
        json={
            "instance_id": instance_id,
            "field_id": field_id,
            "decision": "edit",
            "value": {"value": None},
        },
    )
    assert cleared.status_code == 201, cleared.text
    res = await _keep(db_client, run_id, (instance_id, field_id))
    assert [d["value"] for d in res.json()["data"]["decisions"]] == [{"value": 11}]


@pytest.mark.asyncio
async def test_keep_published_refuses_a_question_that_was_not_published(
    db_client: AsyncClient,
    db_session: AsyncSession,
    auth_as_profile: UUID,  # noqa: ARG001
) -> None:
    _, run_id, instance_id, field_id = await _reopened_run(db_client, db_session)
    res = await _keep(db_client, run_id, (instance_id, field_id), (instance_id, str(uuid4())))
    assert res.status_code == 400, res.text
    # One request, one transaction: the valid coordinate was not kept either.
    view = (await db_client.get(f"/api/v1/runs/{run_id}/view")).json()["data"]
    assert view["decisions"] == []


@pytest.mark.asyncio
async def test_keep_published_is_refused_once_consensus_started(
    db_client: AsyncClient,
    db_session: AsyncSession,
    auth_as_profile: UUID,  # noqa: ARG001
) -> None:
    _, run_id, instance_id, field_id = await _reopened_run(db_client, db_session)
    adv = await db_client.post(f"/api/v1/runs/{run_id}/advance", json={"target_stage": "consensus"})
    assert adv.status_code == 200, adv.text
    res = await _keep(db_client, run_id, (instance_id, field_id))
    assert res.status_code == 400, res.text
