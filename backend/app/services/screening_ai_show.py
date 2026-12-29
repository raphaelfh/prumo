"""The replies that show what the AI found: beside answered records, in Second look, one record
opened, and the kept records that a finished random check found the AI would have dropped.

Each holds the project row for share (``check_open``), asks ``may_see``, and flushes a mark
(``screening_ai_views``) of all it gives: the endpoint commits, then replies. ``hidden`` never
says why. Not read, not yet for you and waiting for a colleague cost the same queries and give
the same body.
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import TITLE_ABSTRACT
from app.models.screening_ai import ScreeningAiCheck
from app.repositories.project_repository import ProjectRepository
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.common import ApiErrorCode
from app.schemas.screening import ScreeningAssignmentRef, ScreeningPhase
from app.schemas.screening_ai import (
    ScreeningAiDifferenceRead,
    ScreeningAiFindingRead,
    ScreeningAiFindingsRead,
    ScreeningAiPlaceRead,
    ScreeningAiQuoteRead,
    ScreeningAiResultRead,
    ScreeningAiUnfit,
)
from app.schemas.screening_ai_only import ScreeningAiMissedRead
from app.schemas.screening_match import CheckedFinding, FoundQuote, MatchCriterion
from app.services.ai_start import model_label
from app.services.screening_ai_checks import speaks_against
from app.services.screening_ai_differences import differences_for, show_differences
from app.services.screening_ai_line import line_now
from app.services.screening_ai_reading import identity_now, refuse_phase
from app.services.screening_ai_results import (
    Reading,
    Standing,
    check_open,
    may_see,
    readings_of,
    standing,
)
from app.services.screening_assignment_states import (
    AssignmentSnapshot,
    assignment_states,
    may_join,
)
from app.services.screening_errors import ScreeningStateError, hidden_by_check
from app.services.screening_policy import load_policy
from app.services.screening_settings import screening_roles

#: Fewer readings than this give no place.
PLACE_FROM = 20


# --- beside an answered record ----------------------------------------------------------------


def _unfit(reading: Reading, decision: str | None) -> ScreeningAiUnfit | None:
    if decision == "exclude" and reading.nothing_against:
        return ScreeningAiUnfit(kind="nothing_against", criteria=reading.unclear)
    if decision in ("include", "maybe") and reading.against:
        return ScreeningAiUnfit(kind="against", criteria=reading.against)
    return None


async def read_results(
    db: AsyncSession,
    *,
    project_id: UUID,
    phase: ScreeningPhase,
    person_id: UUID,
    assignment_ids: Sequence[UUID],
) -> list[ScreeningAiResultRead]:
    """The match beside each record the person may see it for; flushes the marks of what it gives.
    An id of another project or phase, or of a record that left, reads as any other hidden."""
    refuse_phase(phase)
    await ProjectRepository(db).settings_for_share(project_id)
    policy = await load_policy(db, project_id)
    choice = policy.title_abstract
    visible: dict[UUID, AssignmentSnapshot] = {}
    if choice.ai_match:
        checking = await check_open(db, project_id)
        roles = await screening_roles(db, project_id, person_id)
        snapshots = await assignment_states(
            db, project_id=project_id, phase=phase, policy=policy, assignment_ids=assignment_ids
        )
        answered = await ScreeningRepository(db).ever_answered(
            project_id=project_id, reviewer_id=person_id, assignment_ids=assignment_ids
        )
        visible = {
            i: snapshot
            for i, snapshot in snapshots.items()
            if may_see(
                snapshot, choice, roles, person_id, checking=checking, answered=i in answered
            )
        }
    given = {}
    if visible:
        repo = ScreeningAiRepository(db)
        identity = await identity_now(db, project_id, phase)
        readings = await readings_of(db, project_id, phase, list(visible))
        texts = await repo.input_hashes(project_id, phase, list(visible))
        line = await line_now(db, project_id, policy, identity)
        for i, snapshot in visible.items():
            now = standing(readings.get(i, []), identity=identity, text=texts.get(i))
            given[i] = _result(now, snapshot, person_id, line.value if line else None)
        await repo.store_views(
            person_id=person_id,
            what="match",
            shown=[(i, reading.id) for i, (_, reading) in given.items() if reading is not None],
        )
    return [
        given[i][0] if i in given else ScreeningAiResultRead(assignment_id=i, state="hidden")
        for i in assignment_ids
    ]


def _result(
    now: Standing, snapshot: AssignmentSnapshot, person_id: UUID, line: int | None
) -> tuple[ScreeningAiResultRead, Reading | None]:
    """The reply for one record, and the reading it gives something of. An outdated one gives
    only that it is."""
    mine = next((d.decision for d in snapshot.decisions if d.reviewer_id == person_id), None)
    shown = now.reading if now.state == "shown" else None
    read = ScreeningAiResultRead(
        assignment_id=snapshot.assignment_id,
        state=now.state,
        why_not_scored=now.why_not_scored,
        outdated_by=now.outdated_by,
        match=shown.match if shown else None,
        above_line=(
            shown.match >= line
            if shown is not None and shown.match is not None and line is not None
            else None
        ),
        unfit=_unfit(shown, mine) if shown else None,
    )
    return read, shown


# --- Second look ---------------------------------------------------------------------------


async def read_differences(
    db: AsyncSession, *, project_id: UUID, phase: ScreeningPhase, person_id: UUID
) -> list[ScreeningAiDifferenceRead]:
    """What is listed for the person now, in no order of the AI's."""
    refuse_phase(phase)
    await ProjectRepository(db).settings_for_share(project_id)
    policy = await load_policy(db, project_id)
    if not policy.title_abstract.ai_match:
        return []
    snapshots = await assignment_states(db, project_id=project_id, phase=phase, policy=policy)
    listed = await differences_for(
        db, project_id=project_id, policy=policy, person_id=person_id, snapshots=snapshots
    )
    await show_differences(db, person_id, listed)
    return [
        ScreeningAiDifferenceRead(
            assignment_id=i, unclear=difference.reading.unclear, settle=difference.settle
        )
        for i, difference in listed.items()
    ]


# --- one record, opened --------------------------------------------------------------------


async def read_findings(
    db: AsyncSession, ref: ScreeningAssignmentRef, *, person_id: UUID, show_now: bool
) -> ScreeningAiFindingsRead:
    """What the AI found in one record; flushes the mark of what it gives.

    ``show_now`` asks for it before answering. It is refused whatever the record is while
    two people decide or a random check is open, and is nothing on a record that takes no answer
    of the person. Under AI first it is not needed; the suggested side is served there only, of
    today's reading."""
    refuse_phase(ref.phase)
    project_id, phase = ref.project_id, ref.phase
    await ProjectRepository(db).settings_for_share(project_id)
    policy = await load_policy(db, project_id)
    choice = policy.title_abstract
    if show_now and not (choice.ai_match and choice.current == "one_person"):
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_NOT_IN_PHASE,
            "The AI match cannot be shown before the answer here.",
        )
    if not choice.ai_match:
        return ScreeningAiFindingsRead(state="hidden")
    checking = await check_open(db, project_id)
    if show_now and checking:
        raise hidden_by_check()
    repo = ScreeningAiRepository(db)
    roles = await screening_roles(db, project_id, person_id)
    snapshots = await assignment_states(
        db, project_id=project_id, phase=phase, policy=policy, assignment_ids=[ref.id]
    )
    snapshot = snapshots.get(ref.id)
    answered = ref.id in await ScreeningRepository(db).ever_answered(
        project_id=project_id, reviewer_id=person_id, assignment_ids=[ref.id]
    )
    asked = any(
        view.show_now and view.person_id == person_id
        for view in await repo.views(project_id, phase, [ref.id])
    ) or (show_now and snapshot is not None and may_join(snapshot, person_id))
    if snapshot is None or not may_see(
        snapshot, choice, roles, person_id, checking=checking, answered=answered, asked=asked
    ):
        return ScreeningAiFindingsRead(state="hidden")
    listed = await differences_for(
        db, project_id=project_id, policy=policy, person_id=person_id, snapshots=snapshots
    )
    await show_differences(db, person_id, listed)
    settle = listed[ref.id].settle if ref.id in listed else None
    identity = await identity_now(db, project_id, phase)
    readings = await readings_of(db, project_id, phase, [ref.id])
    text = (await repo.input_hashes(project_id, phase, [ref.id])).get(ref.id)
    now = standing(readings.get(ref.id, []), identity=identity, text=text)
    reading = now.reading
    if reading is None or now.state == "not_scored":
        return ScreeningAiFindingsRead(
            state=now.state, why_not_scored=now.why_not_scored, settle=settle
        )
    criteria, sentence = await repo.words(reading.id)
    place = None
    if now.state == "shown" and reading.match is not None:
        read, lower = await repo.place(project_id, phase, identity, reading.match)
        if read >= PLACE_FROM:
            place = ScreeningAiPlaceRead(percent=100 * lower // read, read=read)
    await repo.store_views(
        person_id=person_id,
        what="findings",
        shown=[(ref.id, reading.id)],
        show_now=asked and not answered,
    )
    side = reading.suggested if choice.ai_first and now.state == "shown" else None
    if side is not None:
        await repo.store_views(person_id=person_id, what="suggestion", shown=[(ref.id, reading.id)])
    return ScreeningAiFindingsRead(
        state=now.state,
        outdated_by=now.outdated_by,
        match=reading.match,
        side=side,
        place=place,
        sentence=sentence,
        model=model_label(reading.run.provider, reading.run.model),
        read_at=reading.at,
        findings=[
            _finding(
                CheckedFinding.model_validate(stored),
                criterion,
                same_text=reading.input_hash == text,
            )
            for stored, (_, criterion) in zip(criteria, reading.findings, strict=True)
        ],
        settle=settle,
    )


def _finding(
    finding: CheckedFinding, criterion: MatchCriterion, *, same_text: bool
) -> ScreeningAiFindingRead:
    def quote(found: FoundQuote) -> ScreeningAiQuoteRead:
        lights = same_text and found.source in ("title", "abstract")
        return ScreeningAiQuoteRead(
            source=found.source,
            text=found.text,
            start=found.start if lights else None,
            end=found.end if lights else None,
        )

    return ScreeningAiFindingRead(
        kind=criterion.kind,
        text=criterion.text,
        verdict=finding.verdict,
        speaks_against=speaks_against(finding, criterion),
        quotes=[quote(found) for found in finding.quotes],
    )


# --- after a random check --------------------------------------------------------------------


async def read_missed(
    db: AsyncSession, check: ScreeningAiCheck, *, person_id: UUID
) -> list[ScreeningAiMissedRead]:
    """The records people kept and the AI would have dropped, in the order of the draw, each with
    the first criterion that spoke against it; flushes the marks of what it gives.

    ``check`` passed ``owned_ai_check``, and the caller holds the project row for share. A record
    that left the review, or that waits again, is not among them."""
    project_id = check.project_id
    policy = await load_policy(db, project_id)
    if not policy.title_abstract.ai_match:
        raise ScreeningStateError(
            ApiErrorCode.SCREENING_AI_NOT_IN_PHASE, "The AI is not turned on for this step."
        )
    checking = await check_open(db, project_id)
    if checking:
        raise hidden_by_check()
    only, repo = ScreeningAiOnlyRepository(db), ScreeningAiRepository(db)
    found = await only.missed(check.id)
    ids = [i for i, _ in found]
    roles = await screening_roles(db, project_id, person_id)
    snapshots = await assignment_states(
        db, project_id=project_id, phase=TITLE_ABSTRACT, policy=policy, assignment_ids=ids
    )
    answered = await ScreeningRepository(db).ever_answered(
        project_id=project_id, reviewer_id=person_id, assignment_ids=ids
    )
    given = [
        (i, reading_id)
        for i, reading_id in found
        if i in snapshots
        and may_see(
            snapshots[i],
            policy.title_abstract,
            roles,
            person_id,
            checking=checking,
            answered=i in answered,
            missed=True,
        )
    ]
    titles = await only.titles(project_id, [i for i, _ in given])
    rows = await readings_of(db, project_id, TITLE_ABSTRACT, [i for i, _ in given])
    asked = {reading.id: reading.findings for found in rows.values() for reading in found}
    missed = []
    for i, reading_id in given:
        stored, _ = await repo.words(reading_id)
        finding, criterion = next(
            (finding, criterion)
            for words, (_, criterion) in zip(stored, asked[reading_id], strict=True)
            if speaks_against(finding := CheckedFinding.model_validate(words), criterion)
        )
        missed.append(
            ScreeningAiMissedRead(
                assignment_id=i,
                title=titles[i],
                criterion=criterion.text,
                quote=finding.quotes[0].text,
            )
        )
    await repo.store_views(person_id=person_id, what="findings", shown=given)
    return missed
