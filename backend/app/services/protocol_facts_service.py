"""The protocol as facts: what the rest of prumo reads instead of the stored columns.

``set_criteria`` is the one write: the first general criteria, for another module.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Collection, Mapping, Sequence
from hashlib import sha256
from typing import Any, Literal, cast, get_args
from uuid import UUID

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError
from app.repositories.protocol_version_repository import ProtocolVersionRepository, VersionFacts
from app.schemas.common import ApiErrorCode
from app.schemas.project_details import ReviewTypeValue
from app.schemas.project_overview import OverviewProtocol
from app.schemas.project_protocol import PicotsSlotKey
from app.schemas.protocol_facts import (
    ProtocolCriteriaWrite,
    ProtocolCriterion,
    ProtocolElement,
    ProtocolFacts,
    ProtocolFinal,
    ProtocolGeneralCriteria,
    ProtocolSearchDates,
)
from app.services.project_ai_context import labels_for
from app.services.project_protocol import write_project_columns
from app.services.protocol_fields import (
    canonical_value,
    document_of,
    field_values,
    merged_columns,
)
from app.services.protocol_history import review_type_chosen
from app.services.protocol_marks import Standing, changes_since, standing
from app.services.protocol_needs import protocol_needs
from app.services.protocol_page_service import live_state
from app.services.protocol_version_service import (
    VersionActor,
    owned_protocol_version,
    versioned_write,
)

#: Other modules store criterion ids: any change to the normalisation or to the
#: hash of an id or of ``criteria_hash`` needs a new number here.
CRITERION_RULE = 1

Side = Literal["include", "exclude"]

#: Zero-width space, soft hyphen and BOM: text pasted from Word or PDF carries them unseen.
#: Not the joiners (U+200C, U+200D), which carry meaning in some scripts.
_INVISIBLE = str.maketrans("", "", "\u200b\u00ad\ufeff")


def _ruled_hash(text: str) -> str:
    return f"{CRITERION_RULE}-{sha256(text.encode('utf-8')).hexdigest()[:16]}"


def criterion_id(side: Side, text: str) -> str:
    """The id of a criterion: the same across elements, case, spacing and accent forms.

    Zero-width spaces (U+200B), soft hyphens (U+00AD) and BOMs (U+FEFF) do not count.
    """
    visible = text.translate(_INVISIBLE)
    collapsed = " ".join(unicodedata.normalize("NFC", visible).split())
    normalised = unicodedata.normalize("NFC", collapsed.casefold())
    return _ruled_hash(f"{side}\n{normalised}")


def _criteria(side: Side, texts: Sequence[str]) -> tuple[ProtocolCriterion, ...]:
    return tuple(ProtocolCriterion(id=criterion_id(side, text), text=text) for text in texts)


def _written(text: str) -> str | None:
    return text if text.strip() else None


def facts_of(
    snapshot: Mapping[str, Any],
    *,
    version: int | None,
    revision: int,
    history: Sequence[VersionFacts],
    stale: Collection[str] = (),
    final: ProtocolFinal | None = None,
) -> ProtocolFacts:
    """The facts of ``snapshot``. ``history`` and ``stale`` say what somebody chose."""
    document = document_of(snapshot)
    metadata = document.protocol_metadata
    chosen = review_type_chosen(document.review_type, history=history, stale=stale)
    review_type = document.review_type if chosen else None
    labels = labels_for(review_type)

    elements: list[ProtocolElement] = []
    for key in get_args(PicotsSlotKey):
        slot = getattr(document.picots, key)
        description = _written(slot.description)
        if description is None and not slot.inclusion and not slot.exclusion:
            continue
        elements.append(
            ProtocolElement(
                key=key,
                label=labels[key],
                description=description,
                include=_criteria("include", slot.inclusion),
                exclude=_criteria("exclude", slot.exclusion),
            )
        )
    general = ProtocolGeneralCriteria(
        include=_criteria("include", document.eligibility_criteria.inclusion),
        exclude=_criteria("exclude", document.eligibility_criteria.exclusion),
        notes=_written(document.eligibility_criteria.notes),
    )
    groups: tuple[ProtocolElement | ProtocolGeneralCriteria, ...] = (*elements, general)
    ids = {criterion.id for group in groups for criterion in (*group.include, *group.exclude)}

    return ProtocolFacts(
        version=version,
        revision=revision,
        final=final,
        review_type=review_type,
        title=_written(document.review_title),
        question=_written(metadata.review_question),
        condition=_written(document.condition_studied),
        keywords=tuple(document.review_keywords),
        elements=tuple(elements),
        general=general,
        study_designs=tuple(document.study_design.types),
        date_restrictions=_written(metadata.study_date_restrictions),
        search_dates=ProtocolSearchDates(
            start=_written(metadata.search_date_from), end=_written(metadata.search_date_to)
        ),
        languages=_written(metadata.language_restrictions),
        databases=tuple(metadata.databases),
        strategy=_written(document.search_strategy),
        other_sources=_written(metadata.other_id_methods),
        criteria_hash=_ruled_hash("\n".join(sorted(ids))) if ids else None,
        has_criteria=bool(ids),
    )


def _final(current: Standing, live: Mapping[str, Any]) -> ProtocolFinal | None:
    mark = current.final
    if mark is None or current.marked is None:
        return None
    return ProtocolFinal(
        version=mark.version,
        date=mark.created_at,
        amendment=current.amendment,
        changed_since=len(changes_since(current.marked, live)),
    )


async def protocol_facts(
    db: AsyncSession, project_id: UUID, at: int | Literal["final"] | None = None
) -> ProtocolFacts:
    """The facts of the live text, of the saved version ``at``, or of the final one. Never writes.

    No membership is checked here: the caller has already passed the project's gate
    (the facts route, or a service's own endpoint).

    ``at="final"`` reads the version of the mark in force: after an amendment, the
    amendment's. With nothing final (never marked, or withdrawn) it is a
    ``NotFoundError``; it never reads the live text instead. ``final`` on the result is
    the present mark, whichever text is read.

    The live text can be newer than ``version``: a save that lands during the read, or a
    change made outside the versions, gives a later text with the earlier number. The read
    takes no lock. A caller that stores the number does one of two things:

    - It takes the project lock first, in the same transaction
      (``ProjectRepository(db).lock_for_update(project_id)``), then reads. Every save takes
      that lock, so none can land in between; a change made outside the versions still can.
    - It reads again at the number, ``protocol_facts(db, project_id, at=facts.version)``,
      and works from that text. A saved version never changes, so this pair is always
      exact. Over HTTP (``?version=<n>``) it is the only way.
    """
    # The marks first, as on the page: one that lands during the read is then missing for
    # one read, and never paired with an older text.
    current = await standing(db, project_id)
    if at == "final":
        if current.final is None:
            raise NotFoundError("Final protocol version")
        at = current.final.version
    if at is None:
        state = await live_state(db, project_id)
        return facts_of(
            state.snapshot,
            version=state.latest.number if state.latest else None,
            revision=state.project.protocol_revision,
            history=state.history,
            stale=state.stale,
            final=_final(current, state.snapshot),
        )
    saved = current.row
    if saved is None or saved.number != at:
        saved = await owned_protocol_version(db, project_id=project_id, number=at)
    if current.final is None:
        history, final = await ProtocolVersionRepository(db).facts(project_id), None
    else:
        # ``changed_since`` is of the live text, not of the version read; its history serves both.
        state = await live_state(db, project_id)
        history, final = state.history, _final(current, state.snapshot)
    return facts_of(
        saved.snapshot,
        version=at,
        revision=saved.protocol_revision,
        # What was chosen later was not chosen then.
        history=[version for version in history if version.number <= at],
        final=final,
    )


def counts_of(
    snapshot: Mapping[str, Any],
    *,
    revision: int,
    history: Sequence[VersionFacts],
    stale: Collection[str],
) -> OverviewProtocol:
    """The protocol's numbers on the Overview.

    A criterion counts once per exact text, wherever it is written. Its id would not do:
    ids ignore case and spacing.
    """
    facts = facts_of(snapshot, version=None, revision=revision, history=history, stale=stale)
    groups: tuple[ProtocolElement | ProtocolGeneralCriteria, ...] = (
        *facts.elements,
        facts.general,
    )
    needs = protocol_needs(field_values(snapshot), type_chosen=facts.review_type is not None)
    in_protocol = [need for need in needs if need.section != "registration"]
    return OverviewProtocol(
        inclusion_criteria=len({c.text for group in groups for c in group.include}),
        exclusion_reasons=len({c.text for group in groups for c in group.exclude}),
        question_written=any(element.description for element in facts.elements),
        needed_missing=sum(need.missing for need in in_protocol),
        needed_total=len(in_protocol),
        to_register=sum(need.missing for need in needs if need.section == "registration"),
        # The text of the column, an enum of these values.
        review_type=cast(ReviewTypeValue | None, facts.review_type),
    )


async def protocol_counts(db: AsyncSession, project_id: UUID) -> OverviewProtocol:
    """The numbers of the live text, with the history that says what somebody chose."""
    state = await live_state(db, project_id)
    return counts_of(
        state.snapshot,
        revision=state.project.protocol_revision,
        history=state.history,
        stale=state.stale,
    )


def _has_criteria() -> AppError:
    return AppError(
        code=ApiErrorCode.PROTOCOL_HAS_CRITERIA,
        message="The protocol already has criteria.",
        status_code=status.HTTP_409_CONFLICT,
    )


async def set_criteria(
    db: AsyncSession, project_id: UUID, criteria: ProtocolCriteriaWrite, *, user_id: UUID
) -> ProtocolFacts:
    """Write the first general criteria, as one version; refused once the protocol has any.

    No role is checked here: the caller has passed the manager gate, and commits.
    """

    async def write() -> None:
        # Read and refuse here, under the project row lock: before it, two calls would both pass.
        state = await live_state(db, project_id)
        current = facts_of(
            state.snapshot,
            version=None,
            revision=state.project.protocol_revision,
            history=state.history,
        )
        if current.has_criteria:
            raise _has_criteria()
        sent = {
            "eligibility_criteria.inclusion": criteria.include,
            "eligibility_criteria.exclusion": criteria.exclude,
        }
        cleaned = {key: canonical_value(key, items) for key, items in sent.items()}
        edits = {key: items for key, items in cleaned.items() if items}
        await write_project_columns(
            db, state.project, columns=merged_columns(state.snapshot, edits)
        )

    await versioned_write(db, project_id, actor=VersionActor(user_id=user_id), write=write)
    return await protocol_facts(db, project_id)
