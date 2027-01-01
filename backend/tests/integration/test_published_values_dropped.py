"""A revision never drops what the article had published without somebody being told.

Reopening copies the published values into the revision as nobody's answer, and publishing takes
answers only. So each publish counts the values it would leave out, and refuses until the person
says that number. ``finish-and-publish`` is the same road in one step, for a person alone.
"""

from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import TokenPayload, get_current_user
from app.main import app
from app.models.extraction import ExtractionField, ExtractionRun
from app.models.extraction_versioning import ExtractionTemplateVersion
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionPublishedState,
    ExtractionReviewerReady,
)
from app.services.extraction_review_service import ExtractionReviewService
from app.services.run_lifecycle_service import RunLifecycleService
from tests.integration.conftest import SEED


def _sign_in(profile_id: UUID) -> None:
    async def user() -> TokenPayload:
        return TokenPayload(
            sub=str(profile_id), email="test@example.com", role="authenticated", aal="aal1"
        )

    app.dependency_overrides[get_current_user] = user


@pytest_asyncio.fixture
async def manager(db_session: AsyncSession) -> AsyncGenerator[UUID, None]:
    del db_session  # the seed runs first
    _sign_in(SEED.primary_profile)
    yield SEED.primary_profile


async def _fields(db: AsyncSession, count: int) -> list[UUID]:
    """``count`` questions of the seeded entry, on the form every new run pins."""
    await db.execute(
        delete(ExtractionRun).where(
            ExtractionRun.article_id == SEED.primary_article,
            ExtractionRun.template_id == SEED.primary_template,
        )
    )
    fields = [
        ExtractionField(
            entity_type_id=SEED.primary_entity_type,
            name=f"published_{uuid4().hex}",
            label=f"Question {n}",
            field_type="text",
            sort_order=1000 + n,
        )
        for n in range(count)
    ]
    db.add_all(fields)
    await db.flush()
    version = (
        await db.scalars(
            select(ExtractionTemplateVersion).where(
                ExtractionTemplateVersion.project_template_id == SEED.primary_template,
                ExtractionTemplateVersion.is_active.is_(True),
            )
        )
    ).one()
    # A narrow snapshot: the tree is read from the live rows, with no required question.
    version.schema_ = {
        "entity_types": [
            {"id": str(SEED.primary_entity_type), "fields": [{"id": str(f.id)} for f in fields]}
        ]
    }
    await db.flush()
    return [field.id for field in fields]


async def _answer(db: AsyncSession, run_id: UUID, field_id: UUID, value: Any, who: UUID) -> None:
    await ExtractionReviewService(db).record_decision(
        run_id=run_id,
        instance_id=SEED.primary_instance,
        field_id=field_id,
        reviewer_id=who,
        decision="edit",
        value={"value": value},
    )


async def _run(db: AsyncSession, fields: list[UUID]) -> UUID:
    """A run in extract where the manager answered every question."""
    lifecycle = RunLifecycleService(db)
    run = await lifecycle.create_run(
        project_id=SEED.primary_project,
        article_id=SEED.primary_article,
        project_template_id=SEED.primary_template,
        user_id=SEED.primary_profile,
    )
    await lifecycle.advance_stage(
        run_id=run.id, target_stage="extract", user_id=SEED.primary_profile
    )
    for n, field_id in enumerate(fields):
        await _answer(db, run.id, field_id, f"answer {n}", SEED.primary_profile)
    return run.id


async def _reopened(db: AsyncSession, fields: list[UUID]) -> UUID:
    """A revision of an article that published every question."""
    lifecycle = RunLifecycleService(db)
    first = await _run(db, fields)
    await lifecycle.advance_stage(
        run_id=first, target_stage="consensus", user_id=SEED.primary_profile
    )
    await lifecycle.approve_and_finalize(run_id=first, user_id=SEED.primary_profile)
    revision, created = await lifecycle.reopen_run(run_id=first, user_id=SEED.primary_profile)
    assert created
    return revision.id


async def _published(db: AsyncSession, run_id: UUID) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(ExtractionPublishedState)
            .where(ExtractionPublishedState.run_id == run_id)
        )
        or 0
    )


async def _stage(db: AsyncSession, run_id: UUID) -> str:
    return (
        await db.execute(select(ExtractionRun.stage).where(ExtractionRun.id == run_id))
    ).scalar_one()


async def _post(client: AsyncClient, run_id: UUID, step: str, body: Any = None) -> Response:
    return await client.post(f"/api/v1/runs/{run_id}/{step}", json=body)


async def _to_consensus(client: AsyncClient, run_id: UUID) -> None:
    moved = await _post(client, run_id, "advance", {"target_stage": "consensus"})
    assert moved.status_code == 200, moved.text


def _told(response: Response, count: int) -> None:
    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert error["code"] == "PUBLISHED_VALUES_DROPPED"
    assert error["details"] == {"count": count}
    assert str(count) in error["message"]


@pytest.mark.asyncio
async def test_publishing_a_revision_says_how_many_published_answers_it_drops(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID
) -> None:
    fields = await _fields(db_session, 4)
    run_id = await _reopened(db_session, fields)
    await _answer(db_session, run_id, fields[0], "corrected", manager)
    await _to_consensus(db_client, run_id)

    _told(await _post(db_client, run_id, "approve-finalize"), 3)
    _told(await _post(db_client, run_id, "approve-finalize", {"drop_published": 2}), 3)
    assert await _stage(db_session, run_id) == "consensus"

    agreed = await _post(db_client, run_id, "approve-finalize", {"drop_published": 3})
    assert agreed.status_code == 200, agreed.text
    assert await _published(db_session, run_id) == 1


@pytest.mark.asyncio
async def test_the_stage_door_meets_the_same_rule(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID
) -> None:
    fields = await _fields(db_session, 2)
    run_id = await _reopened(db_session, fields)
    await _to_consensus(db_client, run_id)
    settled = await _post(
        db_client,
        run_id,
        "consensus",
        {
            "instance_id": str(SEED.primary_instance),
            "field_id": str(fields[0]),
            "mode": "manual_override",
            "value": {"value": "put back"},
        },
    )
    assert settled.status_code == 201, settled.text
    _told(await _post(db_client, run_id, "advance", {"target_stage": "finalized"}), 1)
    assert manager


@pytest.mark.asyncio
async def test_what_has_an_answer_or_left_the_form_is_not_dropped_and_a_blank_is(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID
) -> None:
    fields = await _fields(db_session, 5)
    kept, changed, cleared, gone, blank = fields
    run_id = await _reopened(db_session, fields)
    await ExtractionReviewService(db_session).keep_published(
        run_id=run_id, reviewer_id=manager, coordinates=[(SEED.primary_instance, kept)]
    )
    await _answer(db_session, run_id, changed, "corrected", manager)
    # Cleared by everybody who answered it: as missing as one that nobody touched.
    await _answer(db_session, run_id, cleared, "", SEED.reviewer_profile)
    # One person's blank beside another's answer: the answer is published.
    await _answer(db_session, run_id, changed, "", SEED.reviewer_profile)
    # A question that left the form, and one that was published without an answer.
    run = await db_session.get(ExtractionRun, run_id)
    assert run is not None
    await db_session.execute(
        text("UPDATE public.extraction_fields SET entity_type_id = :other WHERE id = :id"),
        {"other": str(await _other_entity_type(db_session)), "id": str(gone)},
    )
    seed = (
        await db_session.scalars(
            select(ExtractionProposalRecord).where(
                ExtractionProposalRecord.run_id == run_id,
                ExtractionProposalRecord.field_id == blank,
            )
        )
    ).one()
    await db_session.execute(
        text("UPDATE public.extraction_proposal_records SET proposed_value = :v WHERE id = :id"),
        {"v": '{"value": ""}', "id": str(seed.id)},
    )
    db_session.expire_all()
    await _to_consensus(db_client, run_id)

    _told(await _post(db_client, run_id, "approve-finalize"), 1)
    approved = await _post(db_client, run_id, "approve-finalize", {"drop_published": 1})
    assert approved.status_code == 200, approved.text
    assert await _published(db_session, run_id) == 2


async def _other_entity_type(db: AsyncSession) -> UUID:
    """A section of another form."""
    form = await db.scalar(
        text(
            "INSERT INTO public.project_extraction_templates "
            "(project_id, name, framework, created_by, is_active) "
            "SELECT project_id, 'Other form', framework, created_by, false "
            "FROM public.project_extraction_templates WHERE id = :of RETURNING id"
        ),
        {"of": str(SEED.primary_template)},
    )
    found = uuid4()
    await db.execute(
        text(
            "INSERT INTO public.extraction_entity_types "
            "(id, project_template_id, name, label, cardinality, sort_order) "
            "VALUES (:id, :form, 'other_section', 'Other', 'one', 99)"
        ),
        {"id": str(found), "form": str(form)},
    )
    return found


async def _alone(db: AsyncSession) -> None:
    """Everybody but the manager may only look."""
    await db.execute(
        text(
            "UPDATE public.project_members SET role = 'viewer' "
            "WHERE project_id = :p AND user_id <> :me"
        ),
        {"p": str(SEED.primary_project), "me": str(SEED.primary_profile)},
    )


@pytest.mark.asyncio
async def test_a_person_alone_finishes_and_publishes_in_one_step(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID
) -> None:
    fields = await _fields(db_session, 2)
    await _alone(db_session)
    run_id = await _run(db_session, fields)

    done = await _post(db_client, run_id, "finish-and-publish")
    assert done.status_code == 200, done.text
    data = done.json()["data"]
    assert (data["run"]["stage"], data["published_count"]) == ("finalized", 2)
    ready = (
        await db_session.scalars(
            select(ExtractionReviewerReady.is_ready).where(
                ExtractionReviewerReady.run_id == run_id,
                ExtractionReviewerReady.reviewer_id == manager,
            )
        )
    ).one()
    assert ready is True


@pytest.mark.asyncio
async def test_a_refused_one_step_publish_leaves_the_article_as_it_was(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID
) -> None:
    fields = await _fields(db_session, 3)
    await _alone(db_session)
    run_id = await _reopened(db_session, fields)
    await _answer(db_session, run_id, fields[0], "corrected", manager)

    _told(await _post(db_client, run_id, "finish-and-publish"), 2)
    db_session.expire_all()
    assert await _stage(db_session, run_id) == "extract"
    assert await _published(db_session, run_id) == 0

    agreed = await _post(db_client, run_id, "finish-and-publish", {"drop_published": 2})
    assert agreed.status_code == 200, agreed.text


@pytest.mark.asyncio
async def test_one_step_publishing_is_only_for_a_person_alone(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID
) -> None:
    assert manager
    run_id = await _run(db_session, await _fields(db_session, 1))
    refused = await _post(db_client, run_id, "finish-and-publish")
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "NOT_ALONE"
    assert await _stage(db_session, run_id) == "extract"


@pytest.mark.asyncio
async def test_one_step_publishing_needs_the_right_to_publish(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID
) -> None:
    assert manager
    run_id = await _run(db_session, await _fields(db_session, 1))
    _sign_in(SEED.reviewer_profile)
    refused = await _post(db_client, run_id, "finish-and-publish")
    assert refused.status_code == 403, refused.text


async def _others(client: AsyncClient, run_id: UUID) -> str | None:
    view = await client.get(f"/api/v1/runs/{run_id}/view")
    assert view.status_code == 200, view.text
    return view.json()["data"]["others"]


@pytest.mark.asyncio
@pytest.mark.parametrize("now", ["viewer", "gone"])
@pytest.mark.parametrize("value", ["another answer", ""])
async def test_answers_of_somebody_who_left_are_compared_first(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID, now: str, value: str
) -> None:
    """Their answer to a question the manager left empty would be published unseen."""
    mine, theirs = await _fields(db_session, 2)
    run_id = await _run(db_session, [mine])
    await _answer(db_session, run_id, theirs, value, SEED.reviewer_profile)
    assert await _others(db_client, run_id) == "team"
    await _alone(db_session)
    if now == "gone":
        await db_session.execute(
            text("DELETE FROM public.project_members WHERE project_id = :p AND user_id = :u"),
            {"p": str(SEED.primary_project), "u": str(SEED.reviewer_profile)},
        )
    assert await _others(db_client, run_id) == "left"
    refused = await _post(db_client, run_id, "finish-and-publish")
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "NOT_ALONE"
    db_session.expire_all()
    assert await _stage(db_session, run_id) == "extract"
    assert manager


@pytest.mark.asyncio
async def test_who_else_works_on_an_article_is_told_to_whoever_may_compare(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID
) -> None:
    run_id = await _run(db_session, await _fields(db_session, 1))
    _sign_in(SEED.reviewer_profile)
    assert await _others(db_client, run_id) is None
    _sign_in(manager)
    await _alone(db_session)
    assert await _others(db_client, run_id) == "none"


ENGINE_WORDS = ("transition", "finalize", "approve_and", "stage", "run ", "'")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("step", "body"),
    [
        ("advance", {"target_stage": "consensus"}),
        ("approve-finalize", None),
        ("finish-and-publish", None),
        ("reopen-extraction", None),
    ],
)
async def test_a_step_clicked_twice_answers_in_plain_words(
    db_client: AsyncClient, db_session: AsyncSession, manager: UUID, step: str, body: Any
) -> None:
    fields = await _fields(db_session, 1)
    await _alone(db_session)
    run_id = await _run(db_session, fields)
    lifecycle = RunLifecycleService(db_session)
    await lifecycle.advance_stage(run_id=run_id, target_stage="consensus", user_id=manager)
    await lifecycle.approve_and_finalize(run_id=run_id, user_id=manager)

    again = await _post(db_client, run_id, step, body)
    assert again.status_code == 400, again.text
    message = again.json()["error"]["message"]
    assert "already published" in message
    assert not [word for word in ENGINE_WORDS if word in message.lower()], message
    assert str(run_id) not in message
