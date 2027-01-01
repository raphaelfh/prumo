"""Facts for the Methods paragraph, read from stored rows only.

``prisma_counts`` is called once and returned whole, so every number in the
paragraph is the diagram's number: the sources, with their counts and dates,
are ``counts.identified`` (``identified_by_source``) and removed duplicates are
the ones the live removal predicate names. The per-phase figures are a recount of
the derived assignment states; ``screening_ai_methods`` counts what the AI did and
``screening_ai_only_methods`` what it decided alone; ``reporting_forms_methods`` reads
extraction and quality. Searches that brought no records are named
beside those figures, never in them. Nothing below tells a pending, held or conflict record
from another: one ``waiting`` figure counts them together.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT
from app.repositories.duplicate_predicates import current_duplicate_verdict, in_project
from app.repositories.protocol_version_repository import ProtocolVersionRepository
from app.repositories.row_lookup import by_index
from app.repositories.screening_term_repository import ScreeningTermRunRepository
from app.schemas.reporting_methods import (
    MethodsDedupBasis,
    MethodsEligibilityChanges,
    MethodsFactsRead,
    MethodsPhaseFacts,
    MethodsSorting,
    MethodsTermSuggestions,
)
from app.schemas.screening import ScreeningPhase
from app.services.external_selection_service import active_ids
from app.services.prisma_service import prisma_counts
from app.services.protocol_history import eligibility_changes_since
from app.services.reporting_forms_methods import forms_facts
from app.services.screening_ai_methods import methods_counts
from app.services.screening_ai_only_methods import decision_facts
from app.services.screening_assignment_states import LoadedAssignments, load_assignments
from app.services.screening_policy import ProjectPolicy, load_policy, screening_began_at
from app.services.screening_term_service import one_person_decides
from app.services.search.listing import every_search_has_query, searches_without_records
from app.services.search.suggestions import ai_use

MATCHED_AT_IMPORT = "matched_at_import"


@dataclass(frozen=True)
class _Removals:
    """The removed articles, counted from the verdict that removed each."""

    by_basis: dict[str, int]
    by_rule: int
    by_person: int
    rule_version: int | None


async def _removals(db: AsyncSession, project_id: UUID) -> _Removals:
    """Basis and author of each removed article's current ``duplicate`` verdict, counted.

    "Current" is ``current_duplicate_verdict`` (the row-level half of the removal
    predicate): a later duplicate row that a still later verdict supersedes never
    names the basis. An article with several current verdicts counts once, by its latest.
    ``rule_version`` is the newest among the rule's.
    """
    verdict = aliased(ArticleDuplicateVerdict)
    latest = (
        select(verdict.basis, verdict.rule_version)
        .where(
            verdict.project_id == project_id,
            in_project(verdict.article_id, project_id),
            current_duplicate_verdict(verdict),
        )
        .distinct(verdict.article_id)
        .order_by(verdict.article_id, verdict.created_at.desc(), verdict.id.desc())
        .subquery()
    )
    # A rule's row always has a version and a person's never (CHECKs one_author, rule_shape).
    stmt = select(latest.c.basis, latest.c.rule_version, func.count()).group_by(
        latest.c.basis, latest.c.rule_version
    )
    async with by_index(db):
        rows = (await db.execute(stmt)).tuples().all()
    by_basis: Counter[str] = Counter()
    by_version: Counter[int | None] = Counter()
    for basis, version, count in rows:
        by_basis[basis] += count
        by_version[version] += count
    by_person = by_version.pop(None, 0)
    return _Removals(
        by_basis=dict(by_basis),
        by_rule=by_version.total(),
        by_person=by_person,
        rule_version=max((v for v in by_version if v is not None), default=None),
    )


def dedup_bases(by_basis: dict[str, int], duplicates_removed: int) -> list[MethodsDedupBasis]:
    """The verdict bases, plus the remainder the diagram removes that no verdict explains.

    A negative remainder (the diagram's own invariant break) adds nothing: the
    diagram already warns, and a negative count would be invented.
    """
    out = [MethodsDedupBasis(basis=basis, count=n) for basis, n in sorted(by_basis.items())]
    remainder = duplicates_removed - sum(by_basis.values())
    if remainder > 0:
        out.append(MethodsDedupBasis(basis=MATCHED_AT_IMPORT, count=remainder))
    return out


async def _eligibility_changes(
    db: AsyncSession, project_id: UUID
) -> MethodsEligibilityChanges | None:
    """Criteria and PICOTS changes since screening began; ``None`` while it has not."""
    began = await screening_began_at(db, project_id)
    if began is None:
        return None
    history = await ProtocolVersionRepository(db).facts(project_id)
    dates = eligibility_changes_since(history, began)
    return MethodsEligibilityChanges(
        count=len(dates), dates=dates, recorded_from=history[0].created_at if history else None
    )


def _phase_facts(
    loaded: LoadedAssignments, policy: ProjectPolicy, phase: ScreeningPhase, selected: set[UUID]
) -> MethodsPhaseFacts:
    """Recount one phase. A phase nobody screens now has no records, only its past changes."""
    screened = policy.has_full_text if phase == FULL_TEXT else policy.configured
    counted: Counter[str] = Counter()
    for snapshot in loaded.states(phase, policy).values() if screened else ():
        outcome = snapshot.state.outcome
        if outcome is None:
            untouched = not snapshot.decisions and snapshot.ruling is None
            counted["waiting"] += not (untouched and snapshot.article_id in selected)
            continue
        if outcome.kind == "ai":
            continue  # nobody answered it: ``screening_ai`` counts what the AI decided
        # A ruling with no answer beside it is one person's too.
        counted["decided_by_one" if len(snapshot.decisions) < 2 else "decided_by_two"] += 1
        # A ruling can also settle a Maybe or a report found later, where nobody differed.
        answers = {
            (d.decision, d.exclusion_reason if phase == FULL_TEXT else None)
            for d in snapshot.decisions
        }
        if snapshot.settled_after_merge:
            counted["settled_after_merge"] += 1
        elif outcome.kind == "arbitrated" and len(answers) > 1:
            assert snapshot.ruling is not None  # only a ruling gives an arbitrated outcome
            pair = snapshot.seats(snapshot.ruling.decided_by)
            counted["settled_by_pair" if pair else "settled_by_other"] += 1
    return MethodsPhaseFacts(
        decided_by_one=counted["decided_by_one"],
        decided_by_two=counted["decided_by_two"],
        waiting=counted["waiting"],
        settled_by_pair=counted["settled_by_pair"],
        settled_by_other=counted["settled_by_other"],
        settled_after_merge=counted["settled_after_merge"],
        choice_changes=list(policy.phase(phase).decided_anew),
    )


def _sorting(
    loaded: LoadedAssignments, policy: ProjectPolicy, *, waiting: int
) -> MethodsSorting | None:
    """The order the title/abstract answers were given in, from the answers alone: whether
    anybody sorts now is nobody else's to read."""
    if not policy.configured:
        return None
    if waiting and policy.phase(TITLE_ABSTRACT).current == "two_people":
        return MethodsSorting(answers=None, sorted_answers=None, unrecorded=None, versions=None)
    by_version = Counter(
        decision.sorting_version
        for assignment_id in loaded.title_abstract.values()
        for decision in loaded.decisions.get(assignment_id, ())
    )
    versions = sorted(version for version in by_version if version)
    return MethodsSorting(
        answers=by_version.total(),
        sorted_answers=sum(by_version[version] for version in versions),
        unrecorded=by_version[None],
        versions=versions,
    )


async def _term_suggestions(
    db: AsyncSession, project_id: UUID, policy: ProjectPolicy, *, waiting: int
) -> MethodsTermSuggestions | None:
    """Held back while two people decide and a record of either phase waits, from everybody:
    one more in use would tell of a colleague's work."""
    if not policy.configured or (waiting and not one_person_decides(policy)):
        return None
    suggested, used = await ScreeningTermRunRepository(db).counted(project_id)
    return MethodsTermSuggestions(suggested=suggested, used=used) if suggested else None


async def methods_facts(db: AsyncSession, project_id: UUID) -> MethodsFactsRead:
    counts = await prisma_counts(db, project_id)
    policy = await load_policy(db, project_id)
    removals = await _removals(db, project_id)
    loaded = await load_assignments(db, project_id=project_id, phase=FULL_TEXT, every_phase=True)
    selected = set(await active_ids(db, project_id))
    title_abstract = _phase_facts(loaded, policy, TITLE_ABSTRACT, selected)
    full_text = _phase_facts(loaded, policy, FULL_TEXT, selected)
    return MethodsFactsRead(
        sources=counts.identified,
        dedup_bases=dedup_bases(removals.by_basis, counts.duplicates_removed),
        duplicates_by_rule=removals.by_rule,
        duplicates_by_person=removals.by_person,
        duplicate_rule_version=removals.rule_version,
        title_abstract=title_abstract,
        full_text=full_text,
        full_text_in_progress=counts.full_text_in_progress,
        reports_not_retrieved=counts.reports_not_retrieved,
        external_groups=counts.externally_selected_groups,
        eligibility_changes_after_screening=await _eligibility_changes(db, project_id),
        counts=counts,
        searches_without_records=await searches_without_records(db, project_id),
        sorting=_sorting(loaded, policy, waiting=title_abstract.waiting),
        term_suggestions=await _term_suggestions(
            db, project_id, policy, waiting=title_abstract.waiting + full_text.waiting
        ),
        screening_ai=await methods_counts(
            db, project_id, loaded, policy, waiting=title_abstract.waiting
        ),
        ai_decisions=await decision_facts(db, project_id, loaded.states(TITLE_ABSTRACT, policy)),
        forms=await forms_facts(db, project_id),
        search_term_suggestions=await ai_use(db, project_id),
        every_search_has_query=await every_search_has_query(db, project_id),
    )
