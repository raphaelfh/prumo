"""Methods facts of data extraction and quality assessment: published reports only."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionRun, ExtractionRunStage, TemplateKind
from app.models.extraction_versioning import ExtractionTemplateVersion
from app.models.extraction_workflow import (
    ExtractionProposalRecord,
    ExtractionPublishedState,
    ExtractionReviewerDecisionType,
)
from app.seed_probast_ai import _PROBAST_AI_TEMPLATE_ID
from app.seed_probast_ai_data import _PAI_SCOPE_RULES
from app.services.extraction_export_service import ExportMode
from app.services.run_lifecycle_service import RunLifecycleService
from app.services.template_versioning import clone_template
from tests.integration.conftest import SEED, clone_charms, make_ai_proposal
from tests.integration.fixtures.review_scope import ReviewScope, build_review_scope
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.export_fixtures import export_service, make_run, record_decision
from tests.integration.helpers.qa_fixtures import GLOBAL_PROBAST_ID
from tests.integration.helpers.screening_fixtures import add_member, make_screening_article
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = pytest.mark.asyncio

MANAGER = SEED.primary_profile
EDIT = ExtractionReviewerDecisionType.EDIT


@dataclass
class _World:
    db: AsyncSession
    scope: ReviewScope
    template: UUID

    async def run(self, article: UUID) -> ExtractionRun:
        return await make_run(
            self.db,
            project_id=self.scope.project_id,
            article_id=article,
            template_id=self.template,
            profile_id=MANAGER,
        )

    async def questions(self, run: ExtractionRun, count: int = 2) -> list[tuple[UUID, UUID]]:
        """The first ``count`` questions of the run's report."""
        rows = await self.db.execute(
            text(
                "SELECT i.id, f.id FROM public.extraction_instances i "
                "JOIN public.extraction_fields f ON f.entity_type_id = i.entity_type_id "
                "WHERE i.article_id = :a AND i.template_id = :t ORDER BY i.id, f.id LIMIT :n"
            ),
            {"a": str(run.article_id), "t": str(run.template_id), "n": count},
        )
        found = [(UUID(str(i)), UUID(str(f))) for i, f in rows.all()]
        assert len(found) == count
        return found

    async def answer(self, run: ExtractionRun, question: tuple[UUID, UUID], who: UUID, value: str):
        await record_decision(
            self.db,
            run_id=run.id,
            instance_id=question[0],
            field_id=question[1],
            reviewer_id=who,
            decision=EDIT,
            value={"value": value},
        )

    async def publish(self, run: ExtractionRun, by: dict[tuple[UUID, UUID], UUID]) -> None:
        for (instance_id, field_id), person in by.items():
            self.db.add(
                ExtractionPublishedState(
                    id=uuid4(),
                    run_id=run.id,
                    instance_id=instance_id,
                    field_id=field_id,
                    value={"value": "x"},
                    published_by=person,
                )
            )
        run.stage = ExtractionRunStage.FINALIZED.value
        await self.db.flush()


@pytest.fixture
async def world(db_session: AsyncSession) -> _World:
    scope = await build_review_scope(db_session)
    template = (await clone_charms(db_session, scope.project_id, MANAGER)).project_template_id
    return _World(db_session, scope, template)


async def _forms(db: AsyncSession, project_id: UUID, profile: UUID = MANAGER) -> dict[str, Any]:
    async with client_as(str(profile), db) as client:
        resp = await client.get(f"/api/v1/projects/{project_id}/reporting/methods")
    assert resp.status_code == 200, resp.text
    return resp.json()["data"]["forms"]


async def test_who_answered_and_who_settled_each_difference(world: _World) -> None:
    one, two = world.scope.reviewer_1, world.scope.reviewer_2
    alone = await world.run(world.scope.inclusion_a)
    (question,) = await world.questions(alone, 1)
    await world.answer(alone, question, one, "a")
    await world.publish(alone, {question: one})

    both = await world.run(world.scope.inclusion_b)
    agreed, by_pair, by_other = await world.questions(both, 3)
    for question, other in ((agreed, "a"), (by_pair, "b"), (by_other, "b")):
        await world.answer(both, question, one, "a")
        await world.answer(both, question, two, other)
    await world.publish(both, {agreed: one, by_pair: two, by_other: MANAGER})

    facts = await _forms(world.db, world.scope.project_id)
    assert facts["in_review"] == 2
    (form,) = facts["forms"]
    assert form == {
        "kind": "extraction",
        "name": form["name"],
        "versions": [1],
        "published": 2,
        "incomplete": 0,
        "by_one": 1,
        "by_two": 1,
        "questions_by_two": 3,
        "differed": 2,
        "settled_by_answerer": 1,
        "settled_by_other": 1,
        "ai_reports": 0,
        "ai_models": [],
    }
    assert "CHARMS" in form["name"]


async def test_published_is_the_number_an_export_would_hold(world: _World) -> None:
    for article in (world.scope.inclusion_a, world.scope.unanswered):  # the second not included
        await world.publish(await world.run(article), {})
    (form,) = (await _forms(world.db, world.scope.project_id))["forms"]
    kept, _ = await export_service(world.db, profile_id=MANAGER).eligibility(
        project_id=world.scope.project_id,
        template_id=world.template,
        mode=ExportMode.CONSENSUS,
        candidate_ids=sorted(world.scope.included),
    )
    assert form["published"] == len(kept) == 1
    # Published by a manager over nobody's own answer: who extracted it is not recorded.
    assert (form["by_one"], form["by_two"]) == (0, 0)


async def test_nothing_moves_with_the_work_on_a_report_that_is_not_published(
    world: _World,
) -> None:
    scope = world.scope
    done = await world.run(scope.inclusion_a)
    (question,) = await world.questions(done, 1)
    await world.answer(done, question, scope.reviewer_1, "a")
    await world.publish(done, {question: scope.reviewer_1})
    before = await _forms(world.db, scope.project_id, scope.reviewer_1)

    open_run = await world.run(scope.inclusion_b)
    for question in await world.questions(open_run):
        await make_ai_proposal(
            world.db, run_id=open_run.id, instance_id=question[0], field_id=question[1]
        )
        await world.answer(open_run, question, scope.reviewer_1, "a")
        await world.answer(open_run, question, scope.reviewer_2, "b")
    for stage in (ExtractionRunStage.EXTRACT, ExtractionRunStage.CONSENSUS):
        open_run.stage = stage.value
        await world.db.flush()
        for member in (scope.reviewer_1, scope.reviewer_2, scope.viewer, MANAGER):
            assert await _forms(world.db, scope.project_id, member) == before


async def test_a_reopened_report_leaves_and_comes_back_with_who_answered_before(
    world: _World,
) -> None:
    scope = world.scope
    first = await world.run(scope.inclusion_a)
    (question,) = await world.questions(first, 1)
    await world.answer(first, question, scope.reviewer_1, "a")
    await world.answer(first, question, scope.reviewer_2, "b")
    await world.publish(first, {question: scope.reviewer_1})
    published = await _forms(world.db, scope.project_id)

    again, created = await RunLifecycleService(world.db).reopen_run(
        run_id=first.id, user_id=MANAGER
    )
    assert created
    assert (await _forms(world.db, scope.project_id))["forms"] == []

    await world.publish(again, {question: MANAGER})
    assert await _forms(world.db, scope.project_id) == published
    (form,) = published["forms"]
    assert (form["by_two"], form["differed"], form["settled_by_answerer"]) == (1, 1, 1)


async def test_the_ai_is_named_with_the_reports_it_suggested_answers_in(world: _World) -> None:
    run = await world.run(world.scope.inclusion_a)
    new, old = await world.questions(run)
    for question, how in (
        (new, {"generation_snapshot": {"model": "model-b"}, "provenance": {"model": "ignored"}}),
        (old, {"provenance": {"model": "model-a"}}),
    ):
        world.db.add(
            ExtractionProposalRecord(
                run_id=run.id,
                instance_id=question[0],
                field_id=question[1],
                source="ai",
                proposed_value={"value": "x"},
                **how,
            )
        )
    await world.publish(run, {})
    await world.publish(await world.run(world.scope.inclusion_b), {})
    (form,) = (await _forms(world.db, world.scope.project_id))["forms"]
    assert (form["published"], form["ai_reports"]) == (2, 1)
    assert form["ai_models"] == ["model-a", "model-b"]


async def _assess(world: _World, global_tool: UUID) -> tuple[ExtractionRun, dict[str, Any]]:
    """An assessment of the first included report, and its questions by section and name."""
    tool = await clone_template(
        world.db,
        project_id=world.scope.project_id,
        global_template_id=global_tool,
        user_id=MANAGER,
        kind=TemplateKind.QUALITY_ASSESSMENT,
    )
    run = await make_run(
        world.db,
        project_id=world.scope.project_id,
        article_id=world.scope.inclusion_a,
        template_id=tool.project_template_id,
        profile_id=MANAGER,
        kind=TemplateKind.QUALITY_ASSESSMENT,
    )
    schema = await world.db.scalar(
        select(ExtractionTemplateVersion.schema_).where(
            ExtractionTemplateVersion.id == run.version_id
        )
    )
    entries = dict(
        (
            await world.db.execute(
                text(
                    "SELECT entity_type_id, id FROM public.extraction_instances "
                    "WHERE article_id = :a AND template_id = :t"
                ),
                {"a": str(run.article_id), "t": str(run.template_id)},
            )
        )
        .tuples()
        .all()
    )
    return run, {
        (section["name"], field["name"]): (
            field["is_required"],
            (entries[UUID(section["id"])], UUID(field["id"])),
        )
        for section in schema["entity_types"]
        for field in section["fields"]
    }


async def _incomplete(world: _World) -> list[tuple[int, int]]:
    forms = (await _forms(world.db, world.scope.project_id))["forms"]
    return [(form["published"], form["incomplete"]) for form in forms]


async def test_an_assessment_published_with_a_required_question_left_is_counted(
    world: _World,
) -> None:
    run, questions = await _assess(world, GLOBAL_PROBAST_ID)
    required = [question for needed, question in questions.values() if needed]
    left, answered = required[0], required[1:]
    await world.publish(run, dict.fromkeys(answered, MANAGER))
    assert await _incomplete(world) == [(1, 1)]
    # A question that is not required asks for nothing.
    await world.publish(run, {left: MANAGER})
    assert await _incomplete(world) == [(1, 0)]


async def test_what_the_study_type_leaves_out_is_not_missing(world: _World) -> None:
    run, questions = await _assess(world, _PROBAST_AI_TEMPLATE_ID)
    left_out = _PAI_SCOPE_RULES["excludes"]["development_only"]
    classifier = _PAI_SCOPE_RULES["classifier"]
    for (section, _), (needed, question) in questions.items():
        if needed and section not in left_out:
            await world.publish(run, {question: MANAGER})
    assert await _incomplete(world) == [(1, 1)]
    _, (entry, field) = questions[(classifier["section"], classifier["field"])]
    await world.db.execute(
        text(
            "UPDATE public.extraction_published_states "
            "SET value = jsonb_build_object('value', 'development_only') "
            "WHERE run_id = :r AND instance_id = :i AND field_id = :f"
        ),
        {"r": str(run.id), "i": str(entry), "f": str(field)},
    )
    assert await _incomplete(world) == [(1, 0)]


async def test_an_inactive_form_is_not_described(world: _World) -> None:
    await world.publish(await world.run(world.scope.inclusion_a), {})
    await world.db.execute(
        text("UPDATE public.project_extraction_templates SET is_active = false WHERE id = :id"),
        {"id": str(world.template)},
    )
    facts = await _forms(world.db, world.scope.project_id)
    assert facts == {"in_review": 2, "selected_outside": 0, "forms": []}


async def test_without_screening_every_record_is_in_the_review(db_session: AsyncSession) -> None:
    project = await make_project(db_session)
    await add_member(db_session, project, "reviewer")
    for title in ("One", "Two", "Three"):
        await make_screening_article(db_session, project, title=title)
    assert await _forms(db_session, project) == {"in_review": 3, "selected_outside": 0, "forms": []}
