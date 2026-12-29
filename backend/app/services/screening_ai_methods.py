"""What Methods says of the AI in title and abstract screening: a recount of rows at each read.

The same for every member. An answer, a second look or an agreement counts only on a record that
has an outcome, so no figure tells that a colleague answered one that still waits. Agreement and
the second look are held back from everybody while a record waits: read before and after one
answer, they would tell what the AI found there; so would what was followed under AI first. A
random check holds them back too, until it ends.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Sequence
from itertools import pairwise
from typing import cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.models.screening_ai import ScreeningAiCheck
from app.repositories.screening_ai_only_repository import ScreeningAiOnlyRepository
from app.repositories.screening_ai_repository import (
    GivenAnswer,
    ScreeningAiRepository,
    ViewRow,
)
from app.repositories.screening_repository import ScreeningRepository
from app.schemas.reporting_methods import (
    MethodsAiAgreement,
    MethodsAiAnswers,
    MethodsAiCheck,
    MethodsAiEarlierRun,
    MethodsAiFirst,
    MethodsAiLine,
    MethodsAiLineMove,
    MethodsAiNotScored,
    MethodsAiPhase,
    MethodsAiSecondLook,
    MethodsScreeningAi,
)
from app.schemas.screening_ai_only import CheckEndedHow
from app.schemas.screening_match import MatchSide
from app.services.ai_start import model_label
from app.services.screening_ai_differences import had_seen, speaking_against_the_exclusion
from app.services.screening_ai_line import line_now
from app.services.screening_ai_only import result_of
from app.services.screening_ai_reading import identity_now
from app.services.screening_ai_results import Reading, Standing, readings_of, standing
from app.services.screening_assignment_states import AssignmentSnapshot, LoadedAssignments
from app.services.screening_outcome import is_kept
from app.services.screening_policy import PhasePolicy, ProjectPolicy

_Views = dict[UUID, list[ViewRow]]


async def methods_counts(
    db: AsyncSession,
    project_id: UUID,
    loaded: LoadedAssignments,
    policy: ProjectPolicy,
    *,
    waiting: int,
) -> MethodsScreeningAi | None:
    """The AI facts of the project; ``None`` while no AI was ever let read here. ``waiting`` is
    how many title and abstract records still wait for an answer."""
    earlier = [
        MethodsAiEarlierRun(
            ran_at=run.created_at, model=model_label(run.provider, run.model), records=run.records
        )
        for run in await ScreeningAiRepository(db).earlier_runs(project_id)
    ]
    used = any(choice.ai_match for choice in policy.title_abstract.history)
    if not used and not earlier:
        return None
    checks = await ScreeningAiOnlyRepository(db).checks(project_id)
    return MethodsScreeningAi(
        title_abstract=await _title_abstract(
            db, project_id, loaded, policy, checks, waiting=waiting
        )
        if used
        else None,
        earlier_runs=earlier,
        checks=await _checks(db, project_id, loaded, policy, checks),
    )


async def _checks(
    db: AsyncSession,
    project_id: UUID,
    loaded: LoadedAssignments,
    policy: ProjectPolicy,
    checks: Sequence[ScreeningAiCheck],
) -> list[MethodsAiCheck]:
    """Every check, the oldest first, with the figures of its end. An open one tells only that
    it is there. An answer counts as changed later only by an outcome that stands: one taken back
    would tell that a record waits again."""
    if not checks:
        return []
    only = ScreeningAiOnlyRepository(db)
    asked = await only.asked_with(project_id, [check.identity for check in checks])
    records = loaded.states(TITLE_ABSTRACT, policy)
    changed: Counter[UUID] = Counter()
    for check_id, record, said in await only.judged(project_id):
        outcome = records[record].state.outcome if record in records else None
        changed[check_id] += outcome is not None and outcome.decision != said
    told = []
    for check in reversed(checks):
        provider, model, version = asked[check.identity]
        result = result_of(check)
        judged = check.ended_how in ("finished", "too_few")
        told.append(
            MethodsAiCheck(
                number=check.number,
                started_at=check.started_at,
                ended_at=check.ended_at,
                ended_how=cast("CheckEndedHow | None", check.ended_how),
                people=2 if check.needed == 2 else 1,
                model=model_label(provider, model),
                prompt_version=version,
                drawn=check.drawn,
                answered=check.answered,
                kept=check.kept,
                left_the_review=check.left_review,
                dropped=result.dropped if result else None,
                shown_percent=result.shown_percent if result else None,
                placed_before=check.placed_before,
                seen_before=check.seen_before,
                changed_later=changed[check.id] if judged else None,
            )
        )
    return told


async def _title_abstract(
    db: AsyncSession,
    project_id: UUID,
    loaded: LoadedAssignments,
    policy: ProjectPolicy,
    checks: Sequence[ScreeningAiCheck],
    *,
    waiting: int,
) -> MethodsAiPhase:
    repo = ScreeningAiRepository(db)
    records = loaded.states(TITLE_ABSTRACT, policy)
    ids = list(records)
    decided = {i: s for i, s in records.items() if s.state.outcome is not None}
    identity = await identity_now(db, project_id, TITLE_ABSTRACT)
    readings = await readings_of(db, project_id, TITLE_ABSTRACT, ids)
    texts = await repo.input_hashes(project_id, TITLE_ABSTRACT, list(readings))
    today = {
        i: standing(rows, identity=identity, text=texts.get(i)) for i, rows in readings.items()
    }
    views: _Views = defaultdict(list)
    for view in await repo.views(project_id, TITLE_ABSTRACT, ids):
        views[view.assignment_id].append(view)
    given: dict[UUID, list[GivenAnswer]] = defaultdict(list)
    for answer in await repo.given_answers(project_id, TITLE_ABSTRACT, ids):
        given[answer.assignment_id].append(answer)
    further = await ScreeningRepository(db).answered_at_full_text(
        project_id=project_id, article_ids=[s.article_id for s in decided.values()]
    )
    unsettled = {
        i
        for i, snapshot in decided.items()
        if snapshot.article_id not in further
        and speaking_against_the_exclusion(snapshot, readings.get(i, []), views[i]) is not None
    }
    # One selected elsewhere waits for nobody, but whoever answers it would move the figures too.
    held_back = (
        waiting > 0
        or any(check.ended_at is None for check in checks)
        or any(
            reading.outcome == "read"
            for i in records.keys() - decided.keys()
            for reading in readings.get(i, ())
        )
    )
    states = Counter(now.state for now in today.values())
    why = Counter(now.why_not_scored for now in today.values())
    read = sorted(
        (r for rows in readings.values() for r in rows if r.outcome == "read"),
        key=lambda r: r.at,
    )
    return MethodsAiPhase(
        models=_distinct([model_label(r.run.provider, r.run.model) for r in read]),
        prompt_versions=_distinct([r.run.prompt_version for r in read]),
        first_read_at=read[0].at if read else None,
        last_read_at=read[-1].at if read else None,
        read=states["shown"],
        not_scored=MethodsAiNotScored(no_abstract=why["no_abstract"], failed=why["failed"]),
        outdated=states["outdated"],
        answers=_answers(decided, given, views),
        ai_first=_ai_first(
            decided, policy.title_abstract, readings, views, checks, held_back=held_back
        ),
        rulings_after=sum(
            s.ruling is not None and had_seen(views[i], s.ruling.decided_by, s.ruling.created_at)
            for i, s in decided.items()
        ),
        second_look=None if held_back else _second_look(decided, given, views, unsettled),
        full_text_answers_after=_full_text_after(loaded, policy, records, views),
        line=await _line(db, project_id, policy, identity),
        agreement=None if held_back else _agreement(decided, today, views),
    )


def _distinct(names: Sequence[str]) -> list[str]:
    """In the order of first use."""
    return list(dict.fromkeys(names))


def _answers(
    decided: dict[UUID, AssignmentSnapshot],
    given: dict[UUID, list[GivenAnswer]],
    views: _Views,
) -> MethodsAiAnswers:
    counted: Counter[str] = Counter()
    for i, snapshot in decided.items():
        for answer in snapshot.decisions:
            person, at = answer.reviewer_id, answer.created_at
            if not had_seen(views[i], person, at):
                counted["before"] += 1
                continue
            counted["after"] += 1
            unseen = [
                g
                for g in given[i]
                if g.person_id == person and not g.ruling and not had_seen(views[i], person, g.at)
            ]
            counted["changed"] += bool(unseen) and unseen[-1].decision != answer.decision
    return MethodsAiAnswers(
        before=counted["before"], after=counted["after"], changed_after=counted["changed"]
    )


def _ai_first(
    decided: dict[UUID, AssignmentSnapshot],
    choice: PhasePolicy,
    readings: dict[UUID, list[Reading]],
    views: _Views,
    checks: Sequence[ScreeningAiCheck],
    *,
    held_back: bool,
) -> MethodsAiFirst | None:
    """The answers that count now and were given while AI first was the choice, each in one of
    three counts by what the AI had shown the person of the record. One given during a random
    check is in none: the draw brought the record."""
    if not any(c.match_shows == "before" for c in choice.history):
        return None
    counted: Counter[str] = Counter()
    for i, snapshot in decided.items():
        for answer in snapshot.decisions:
            at = answer.created_at
            if not choice.ai_first_at(at) or any(
                check.started_at <= at and (check.ended_at is None or at <= check.ended_at)
                for check in checks
            ):
                continue
            had = [
                v
                for v in views[i]
                if v.person_id == answer.reviewer_id and v.first_seen_at <= answer.created_at
            ]
            if any(v.what in ("findings", "second_look") for v in had):
                counted["findings"] += 1
            else:
                counted["placed" if had else "neither"] += 1
            side = _suggested(had, readings.get(i, []))
            if side in ("include", "exclude"):
                followed = (side == "exclude") == (answer.decision == "exclude")
                counted["followed" if followed else "not"] += 1
    return MethodsAiFirst(
        findings_shown=counted["findings"],
        placed=counted["placed"],
        neither=counted["neither"],
        followed=None if held_back else counted["followed"],
        not_followed=None if held_back else counted["not"],
    )


def _suggested(had: Sequence[ViewRow], readings: Sequence[Reading]) -> MatchSide | None:
    """The last suggestion the person was shown."""
    suggestions = [v for v in had if v.what == "suggestion"]
    if not suggestions:
        return None
    last = max(suggestions, key=lambda v: v.first_seen_at)
    return next((r.suggested for r in readings if r.id == last.suggestion_id), None)


def _second_look(
    decided: dict[UUID, AssignmentSnapshot],
    given: dict[UUID, list[GivenAnswer]],
    views: _Views,
    unsettled: set[UUID],
) -> MethodsAiSecondLook:
    counted: Counter[str] = Counter(waiting=len(unsettled))
    for i in decided.keys() - unsettled:
        settled = [
            g
            for g in given[i]
            if not g.withdrawn
            and had_seen([v for v in views[i] if v.what == "second_look"], g.person_id, g.at)
        ]
        if settled:
            counted["kept" if settled[0].decision == "exclude" else "changed"] += 1
    return MethodsAiSecondLook(
        kept=counted["kept"], changed=counted["changed"], waiting=counted["waiting"]
    )


def _full_text_after(
    loaded: LoadedAssignments,
    policy: ProjectPolicy,
    records: dict[UUID, AssignmentSnapshot],
    views: _Views,
) -> int:
    before = {s.article_id: i for i, s in records.items()}
    return sum(
        had_seen(views[before[report.article_id]], answer.reviewer_id, answer.created_at)
        for report in loaded.states(FULL_TEXT, policy).values()
        if report.state.outcome is not None
        for answer in report.decisions
    )


def _agreement(
    decided: dict[UUID, AssignmentSnapshot], today: dict[UUID, Standing], views: _Views
) -> MethodsAiAgreement:
    """Of the outcomes reached before anybody saw a result, whether today's findings fit. A
    record AI first had placed for somebody is left out too: its place told where it stood."""
    counted: Counter[str] = Counter()
    for i, snapshot in decided.items():
        now = today.get(i)
        reading: Reading | None = now.reading if now and now.state == "shown" else None
        if reading is None or any(v.first_seen_at <= snapshot.reached_at for v in views[i]):
            continue
        if reading.lost:
            counted["lost"] += 1
        else:
            counted["fitted" if is_kept(snapshot.state) != bool(reading.against) else "not"] += 1
    return MethodsAiAgreement(
        fitted=counted["fitted"], not_fitted=counted["not"], lost_finding=counted["lost"]
    )


async def _line(
    db: AsyncSession, project_id: UUID, policy: ProjectPolicy, identity: str | None
) -> MethodsAiLine:
    now = await line_now(db, project_id, policy, identity)
    return MethodsAiLine(
        value=now.value if now else None,
        by_hand=now.by_hand if now else False,
        kept=now.kept if now else 0,
        kept_above=now.kept_above if now else None,
        moves=line_moves(policy.title_abstract),
    )


def line_moves(choice: PhasePolicy) -> list[MethodsAiLineMove]:
    """Each time a manager set the line, or went back to the suggested one. Nothing else
    writes a choice that changes neither who decides nor the AI nor when it shows."""
    return [
        MethodsAiLineMove(at=after.created_at, value=after.line)
        for before, after in pairwise(choice.history)
        if (before.decides, before.ai_match, before.match_shows)
        == (after.decides, after.ai_match, after.match_shows)
    ]
